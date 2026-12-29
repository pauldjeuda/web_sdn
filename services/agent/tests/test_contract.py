"""Le même contrat (infra.yaml) est vérifié sur le mode mémoire et sur le mode réel (système simulé)."""

from pathlib import Path
import stat
from threading import Event

from fastapi.testclient import TestClient
import pytest
from starlette.websockets import WebSocketDisconnect

from sdn_agent.backends import MemoryBackend, NotFound, RealBackend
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


def test_no_cloud_configure_ip_et_compte_sans_exposer_le_secret(tmp_path: Path) -> None:
    system = FakeSystem(tmp_path)
    backend = RealBackend(
        OvsDriver(system),
        LibvirtDriver(system, str(tmp_path)),
        str(tmp_path),
        True,
        True,
        "tcp:127.0.0.1:6653",
    )
    backend.put_bridge("s1", {"controller_target": "tcp:127.0.0.1:6653", "fail_mode": "secure", "protocols": "OpenFlow13"})
    backend.put_vm("vm1", VM)

    user_data = system.cloud_init_inputs["user-data"]
    network_config = system.cloud_init_inputs["network-config"]
    password_file = tmp_path / ".vm-password"
    password = password_file.read_text(encoding="ascii").strip()
    assert "name: sdn" in user_data
    import re
    import secrets

    match = re.search(r'plain_text_passwd: "([A-Za-z0-9_-]+)"', user_data)
    assert match is not None
    assert secrets.compare_digest(match.group(1), password)
    assert "10.10.0.11/24" in network_config
    assert VM["mac"] in network_config
    assert "gateway" not in network_config
    assert stat.S_IMODE(password_file.stat().st_mode) == 0o600
    assert (tmp_path / "vm1-cidata.iso").stat().st_mode & 0o077 == 0o040
    backend.delete_vm("vm1")
    assert not (tmp_path / "vm1.qcow2").exists()
    assert not (tmp_path / "vm1-cidata.iso").exists()


def test_console_vnc_est_boucle_locale_et_necessite_une_vm_active(tmp_path: Path) -> None:
    system = FakeSystem(tmp_path)
    backend = RealBackend(
        OvsDriver(system),
        LibvirtDriver(system, str(tmp_path)),
        str(tmp_path),
        True,
        True,
        "tcp:127.0.0.1:6653",
    )
    bridge_backend = {"controller_target": "tcp:127.0.0.1:6653", "fail_mode": "secure", "protocols": "OpenFlow13"}
    backend.put_bridge("s1", bridge_backend)
    backend.put_vm("vm1", VM)
    with pytest.raises(NotFound, match="VM_NOT_RUNNING"):
        backend.console_port("vm1")
    backend.vm_action("vm1", "start")
    assert backend.console_port("vm1") == 5900


def test_route_console_refuse_sans_jeton_et_relaie_des_octets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    system = FakeSystem(tmp_path)
    backend = RealBackend(
        OvsDriver(system),
        LibvirtDriver(system, str(tmp_path)),
        str(tmp_path),
        True,
        True,
        "tcp:127.0.0.1:6653",
    )
    backend.put_bridge("s1", {"controller_target": "tcp:127.0.0.1:6653", "fail_mode": "secure", "protocols": "OpenFlow13"})
    backend.put_vm("vm1", VM)
    backend.vm_action("vm1", "start")
    client = TestClient(create_app(backend))

    with pytest.raises(WebSocketDisconnect) as denied:
        with client.websocket_connect("/vms/vm1/console"):
            pass
    assert denied.value.code == 1008

    written = Event()
    received: list[bytes] = []

    class FakeReader:
        async def read(self, _size: int) -> bytes:
            if not received:
                received.append(b"vnc-frame")
                return received[-1]
            await __import__("asyncio").Future()
            return b""

    class FakeWriter:
        def write(self, data: bytes) -> None:
            received.append(data)
            written.set()

        async def drain(self) -> None:
            return None

        def close(self) -> None:
            return None

        async def wait_closed(self) -> None:
            return None

    async def open_connection(host: str, port: int) -> tuple[FakeReader, FakeWriter]:
        assert host == "127.0.0.1" and port == 5900
        return FakeReader(), FakeWriter()

    monkeypatch.setattr("sdn_agent.main.asyncio.open_connection", open_connection)
    with client.websocket_connect(
        "/vms/vm1/console", headers=AUTH, subprotocols=["binary"]
    ) as websocket:
        assert websocket.receive_bytes() == b"vnc-frame"
        websocket.send_bytes(b"keyboard-input")
        assert written.wait(1)
        websocket.close()
    assert received[-1] == b"keyboard-input"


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
