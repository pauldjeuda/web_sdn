"""Le même contrat (infra.yaml) est vérifié sur le mode mémoire et sur le mode réel (système simulé)."""

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from sdn_agent.backends import MemoryBackend, RealBackend
from sdn_agent.drivers.libvirt_driver import LibvirtDriver
from sdn_agent.drivers.ovs_driver import OvsDriver
from sdn_agent.main import create_app

from .fakes import FakeSystem

AUTH = {"authorization": "Bearer jeton-de-test-0123456789"}
VM = {
    "id": "40000000-0000-4000-8000-000000000001",
    "bridge": "s1",
    "mac": "02:00:00:00:10:01",
    "ip": "10.10.0.11",
    "vcpu": 2,
    "memoire_mo": 1024,
    "disque_go": 10,
    "image": "debian-12",
    "port_name": "v-vm1",
}


@pytest.fixture(autouse=True)
def environment(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ADAPTER_TOKEN", "jeton-de-test-0123456789")
    monkeypatch.setenv("DISKS_DIR", str(tmp_path))
    monkeypatch.setenv("IMAGES_DIR", str(tmp_path))
    (tmp_path / "debian-12.qcow2").write_text("base")


@pytest.fixture(params=["memoire", "reel"])
def client(request: pytest.FixtureRequest, tmp_path: Path) -> TestClient:
    if request.param == "memoire":
        return TestClient(create_app(MemoryBackend()))
    system = FakeSystem(tmp_path)
    backend = RealBackend(
        OvsDriver(system),
        LibvirtDriver(system, str(tmp_path)),
        str(tmp_path),
        True,
        True,
        "tcp:127.0.0.1:6653",
    )
    return TestClient(create_app(backend))


def bridge(client: TestClient, name: str, dpid: str | None = None) -> None:
    body = {
        "controller_target": "tcp:controller:6653",
        "fail_mode": "secure",
        "protocols": "OpenFlow13",
    }
    if dpid:
        body["dpid"] = dpid
    assert client.put(f"/bridges/{name}", json=body, headers=AUTH).status_code == 200


def test_authentification_obligatoire(client: TestClient) -> None:
    assert client.get("/health").status_code == 401
    assert client.get("/inspect", headers={"authorization": "Bearer faux"}).status_code == 401
    assert client.get("/health", headers=AUTH).json()["status"] == "ok"


def test_pont_idempotent_avec_dpid_et_suppression(client: TestClient) -> None:
    bridge(client, "s1", "00000000000000a1")
    bridge(client, "s1", "00000000000000a1")
    bridges = client.get("/inspect", headers=AUTH).json()["bridges"]
    assert [(b["name"], b["dpid"], b["fail_mode"]) for b in bridges] == [
        ("s1", "00000000000000a1", "secure")
    ]
    assert client.delete("/bridges/s1", headers=AUTH).status_code == 204
    assert client.delete("/bridges/s1", headers=AUTH).status_code == 204
    assert client.get("/inspect", headers=AUTH).json()["bridges"] == []


def test_lien_entre_ponts_et_idempotence(client: TestClient) -> None:
    bridge(client, "s1")
    bridge(client, "s2")
    spec = {"bridge_a": "s1", "port_a": "p-s1-s2", "bridge_b": "s2", "port_b": "p-s2-s1"}
    assert client.put("/links/s1-s2", json=spec, headers=AUTH).status_code == 200
    assert client.put("/links/s1-s2", json=spec, headers=AUTH).status_code == 200
    bridges = {b["name"]: b for b in client.get("/inspect", headers=AUTH).json()["bridges"]}
    assert [(p["name"], p["type"], p["peer"]) for p in bridges["s1"]["ports"]] == [
        ("p-s1-s2", "patch", "p-s2-s1")
    ]
    assert bridges["s2"]["ports"][0]["peer"] == "p-s1-s2"
    assert (
        client.delete("/links/s1-s2?port_a=p-s1-s2&port_b=p-s2-s1", headers=AUTH).status_code == 204
    )
    assert (
        client.delete("/links/s1-s2?port_a=p-s1-s2&port_b=p-s2-s1", headers=AUTH).status_code == 204
    )
    assert all(not b["ports"] for b in client.get("/inspect", headers=AUTH).json()["bridges"])


def test_lien_vers_pont_inconnu_ou_boucle_refuse(client: TestClient) -> None:
    bridge(client, "s1")
    unknown = {"bridge_a": "s1", "port_a": "pa", "bridge_b": "zz", "port_b": "pb"}
    assert client.put("/links/x-y", json=unknown, headers=AUTH).status_code == 404
    loop = {"bridge_a": "s1", "port_a": "pa", "bridge_b": "s1", "port_b": "pb"}
    assert client.put("/links/x-y", json=loop, headers=AUTH).status_code == 422


def test_cycle_de_vie_machine(client: TestClient) -> None:
    bridge(client, "s1")
    assert client.put("/vms/vm1", json=VM, headers=AUTH).status_code == 200
    assert client.put("/vms/vm1", json=VM, headers=AUTH).status_code == 200  # idempotent
    vm = client.get("/inspect", headers=AUTH).json()["vms"][0]
    assert (vm["id"], vm["name"], vm["bridge"], vm["mac"], vm["state"]) == (
        VM["id"],
        "vm1",
        "s1",
        VM["mac"],
        vm["state"],
    )
    assert vm["state"] in {"defined", "shutoff"}
    assert client.post("/vms/vm1/start", headers=AUTH).status_code == 202
    assert client.get("/inspect", headers=AUTH).json()["vms"][0]["state"] == "running"
    assert client.post("/vms/vm1/stop", headers=AUTH).status_code == 202
    assert client.get("/inspect", headers=AUTH).json()["vms"][0]["state"] == "shutoff"
    assert client.delete("/vms/vm1", headers=AUTH).status_code == 204
    assert client.delete("/vms/vm1", headers=AUTH).status_code == 204
    assert client.get("/inspect", headers=AUTH).json()["vms"] == []


def test_machine_sur_pont_inconnu_et_actions_sur_machine_inconnue(client: TestClient) -> None:
    assert client.put("/vms/vm1", json=VM, headers=AUTH).status_code == 404
    assert client.post("/vms/inconnue/start", headers=AUTH).status_code == 404
    assert client.post("/vms/inconnue/stop", headers=AUTH).status_code == 404


def test_rattachement_a_un_autre_pont_puis_detachement(client: TestClient) -> None:
    bridge(client, "s1")
    bridge(client, "s2")
    client.put("/vms/vm1", json=VM, headers=AUTH)
    spec = {"bridge": "s2", "port_name": "v-vm1", "mac": VM["mac"]}
    assert client.put("/vms/vm1/attachment", json=spec, headers=AUTH).status_code == 200
    assert client.get("/inspect", headers=AUTH).json()["vms"][0]["bridge"] == "s2"
    assert client.delete("/vms/vm1/attachment", headers=AUTH).status_code == 204
    assert client.get("/inspect", headers=AUTH).json()["vms"][0]["bridge"] is None
    assert client.put("/vms/vm1/attachment", json=spec, headers=AUTH).status_code == 200
    assert client.put("/vms/inconnue/attachment", json=spec, headers=AUTH).status_code == 404
    assert (
        client.put("/vms/vm1/attachment", json={**spec, "bridge": "zz"}, headers=AUTH).status_code
        == 404
    )


def test_entrees_dangereuses_refusees(client: TestClient) -> None:
    assert client.put("/bridges/br;reboot", json={}, headers=AUTH).status_code in {400, 404, 422}
    assert client.put("/vms/vm1", json={**VM, "vcpu": True}, headers=AUTH).status_code == 422
    assert client.put("/vms/vm1", json={**VM, "vcpu": 2.5}, headers=AUTH).status_code == 422
    assert (
        client.put("/vms/vm1", json={**VM, "image": "../../etc/passwd"}, headers=AUTH).status_code
        == 422
    )
    assert client.put("/vms/vm1", json={**VM, "extra": 1}, headers=AUTH).status_code == 422
    assert (
        client.put(
            "/bridges/s1", json={"controller_target": "tcp:x;rm:6653"}, headers=AUTH
        ).status_code
        == 422
    )
    assert (
        client.put("/bridges/s1", json={"fail_mode": "standalone"}, headers=AUTH).status_code == 422
    )


def test_echec_du_pilote_devient_500_sans_detail(tmp_path: Path) -> None:
    system = FakeSystem(tmp_path)
    system.fail_on = "add-br"
    backend = RealBackend(
        OvsDriver(system),
        LibvirtDriver(system, str(tmp_path)),
        str(tmp_path),
        True,
        True,
        "tcp:x:6653",
    )
    response = TestClient(create_app(backend)).put("/bridges/s1", json={}, headers=AUTH)
    assert response.status_code == 500
    assert response.json() == {"detail": "DRIVER_FAILED"}
