"""Agent contre un VRAI Open vSwitch (espace utilisateur). Ignoré si le laboratoire n'est pas démarré.

Démarrer : `bash scripts/lab/ovs-userspace.sh start`, puis exporter `bash scripts/lab/ovs-userspace.sh env`.
"""

import os
import shutil
import subprocess

from fastapi.testclient import TestClient
import pytest

from sdn_agent.backends import RealBackend
from sdn_agent.drivers.libvirt_driver import LibvirtDriver
from sdn_agent.drivers.ovs_driver import OvsDriver
from sdn_agent.drivers.runner import ProcessRunner
from sdn_agent.main import create_app

AUTH = {"authorization": "Bearer jeton-de-test-0123456789"}


def lab_up() -> bool:
    if not shutil.which("ovs-vsctl") or not os.getenv("OVS_RUNDIR"):
        return False
    return subprocess.run(["ovs-vsctl", "--timeout=3", "show"], capture_output=True).returncode == 0


pytestmark = pytest.mark.skipif(not lab_up(), reason="laboratoire OVS non démarré")


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch, tmp_path):
    monkeypatch.setenv("ADAPTER_TOKEN", "jeton-de-test-0123456789")
    runner = ProcessRunner()
    backend = RealBackend(
        OvsDriver(runner, "netdev"),
        LibvirtDriver(runner, str(tmp_path)),
        str(tmp_path),
        True,
        False,
        "tcp:127.0.0.1:6653",
    )
    yield TestClient(create_app(backend))
    for name in ("lab-a", "lab-b"):
        subprocess.run(["ovs-vsctl", "--if-exists", "del-br", name], check=False)


def test_ponts_et_liens_reels(client: TestClient) -> None:
    spec = {"dpid": "00000000000a0001", "controller_target": "tcp:127.0.0.1:6653"}
    assert client.put("/bridges/lab-a", json=spec, headers=AUTH).status_code == 200
    assert client.put("/bridges/lab-a", json=spec, headers=AUTH).status_code == 200
    assert (
        client.put(
            "/bridges/lab-b", json={**spec, "dpid": "00000000000a0002"}, headers=AUTH
        ).status_code
        == 200
    )
    link = {"bridge_a": "lab-a", "port_a": "p-lab-a", "bridge_b": "lab-b", "port_b": "p-lab-b"}
    assert client.put("/links/lab-a-lab-b", json=link, headers=AUTH).status_code == 200
    assert client.put("/links/lab-a-lab-b", json=link, headers=AUTH).status_code == 200

    bridges = {b["name"]: b for b in client.get("/inspect", headers=AUTH).json()["bridges"]}
    assert bridges["lab-a"]["dpid"] == "00000000000a0001"
    assert bridges["lab-a"]["fail_mode"] == "secure"
    assert bridges["lab-a"]["protocols"] == ["OpenFlow13"]
    assert bridges["lab-a"]["controller"] == "tcp:127.0.0.1:6653"
    port = bridges["lab-a"]["ports"][0]
    assert (port["name"], port["type"], port["peer"]) == ("p-lab-a", "patch", "p-lab-b")
    assert port["port_no"] >= 1

    assert (
        client.delete("/links/lab-a-lab-b?port_a=p-lab-a&port_b=p-lab-b", headers=AUTH).status_code
        == 204
    )
    assert (
        client.delete("/links/lab-a-lab-b?port_a=p-lab-a&port_b=p-lab-b", headers=AUTH).status_code
        == 204
    )
    after = {b["name"]: b for b in client.get("/inspect", headers=AUTH).json()["bridges"]}
    assert after["lab-a"]["ports"] == [] and after["lab-b"]["ports"] == []
    assert client.delete("/bridges/lab-a", headers=AUTH).status_code == 204
    assert client.delete("/bridges/lab-b", headers=AUTH).status_code == 204
    assert not {"lab-a", "lab-b"} & {
        b["name"] for b in client.get("/inspect", headers=AUTH).json()["bridges"]
    }


def test_lien_vers_pont_inexistant_refuse(client: TestClient) -> None:
    client.put("/bridges/lab-a", json={}, headers=AUTH)
    link = {"bridge_a": "lab-a", "port_a": "p-x", "bridge_b": "lab-zz", "port_b": "p-y"}
    assert client.put("/links/lab-x", json=link, headers=AUTH).status_code == 404
