import http.client
import json
from pathlib import Path
import ssl
import subprocess
import threading

import pytest

from sdn_controller.core import Controller
from sdn_controller.rest import build_server

from .fake_switch import FakeDatapath

TOKEN = "jeton-de-test-0123456789"
DPID = "0000000000000001"
COOKIE = "0x53444e0000000007"
RULE = {
    "table_id": 0,
    "priority": 200,
    "match": {"in_port": 1, "tcp_dst": 22},
    "actions": [{"type": "drop"}],
}
ROOT = Path(__file__).resolve().parents[3]


def start(core: Controller, tls=None):
    server = build_server(core, TOKEN, "127.0.0.1", 0, tls)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.fixture
def api():
    core = Controller(
        timeout=0.5,
        links=lambda: [
            {
                "src": {"dpid": DPID, "port_no": 2},
                "dst": {"dpid": "0000000000000002", "port_no": 1},
                "state": "up",
            }
        ],
    )
    datapath = FakeDatapath(1, core)
    core.connect(datapath)
    core.install_baseline(datapath)
    server = start(core)
    port = server.server_address[1]

    def call(method, path, body=None, token=TOKEN, raw=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        headers = {"authorization": f"Bearer {token}"} if token else {}
        payload = raw if raw is not None else (json.dumps(body) if body is not None else None)
        connection.request(method, path, payload, headers)
        response = connection.getresponse()
        data = response.read()
        return response.status, (json.loads(data) if data else None)

    yield call, datapath
    server.shutdown()


def test_authentification_par_jeton(api):
    call, _ = api
    assert call("GET", "/health", token=None)[0] == 401
    assert call("GET", "/health", token="faux")[0] == 401
    status, body = call("GET", "/health")
    assert status == 200 and body["openflow"] == "1.3" and body["status"] == "ok"


def test_lecture_switchs_liens_et_flux(api):
    call, _ = api
    status, switches = call("GET", "/switches")
    assert status == 200 and switches[0]["dpid"] == DPID and switches[0]["connected"] is True
    assert call("GET", "/links")[1][0]["dst"]["dpid"] == "0000000000000002"
    status, flows = call("GET", f"/switches/{DPID}/flows")
    assert status == 200 and flows[0]["cookie"] == "0x53444e0000000000"
    assert call("GET", f"/switches/{DPID}/stats/ports")[1][0]["port_no"] == 1
    assert call("GET", "/switches/00000000000000ff/flows") == (
        404,
        {"code": "SWITCH_NOT_CONNECTED"},
    )


def test_cycle_complet_d_un_flux(api):
    call, _ = api
    assert call("PUT", f"/switches/{DPID}/flows/{COOKIE}", RULE) == (200, {"status": "ok"})
    cookies = [f["cookie"] for f in call("GET", f"/switches/{DPID}/flows")[1]]
    assert COOKIE in cookies
    assert call("DELETE", f"/switches/{DPID}/flows/{COOKIE}")[0] == 204
    assert call("DELETE", f"/switches/{DPID}/flows/{COOKIE}")[0] == 204
    assert COOKIE not in [f["cookie"] for f in call("GET", f"/switches/{DPID}/flows")[1]]


def test_entrees_invalides_refusees(api):
    call, datapath = api
    sent = len(datapath.sent)
    assert call("PUT", f"/switches/{DPID}/flows/{COOKIE}", {**RULE, "match": {"x": 1}})[0] == 422
    assert call("PUT", f"/switches/{DPID}/flows/{COOKIE}", raw="{pas du json")[0] == 422
    assert call("PUT", f"/switches/{DPID}/flows/{COOKIE}", raw="x" * 70000)[0] == 413
    assert call("GET", "/switches/1/flows")[0] == 404  # dpid mal formé : route inconnue
    assert call("PUT", f"/switches/{DPID}/flows/0x12", RULE)[0] == 404
    assert call("PUT", f"/switches/{DPID}/meters/3", {"rate_kbps": 0, "burst_kb": 1})[0] == 422
    assert call("PUT", f"/switches/{DPID}/meters/3", raw="[1]")[0] == 422
    assert len(datapath.sent) == sent


def test_meters(api):
    call, datapath = api
    assert call("PUT", f"/switches/{DPID}/meters/3", {"rate_kbps": 500, "burst_kb": 50})[0] == 200
    assert 3 in datapath.meters
    assert call("DELETE", f"/switches/{DPID}/meters/3")[0] == 204
    assert call("DELETE", f"/switches/{DPID}/meters/3")[0] == 204
    assert (
        call("PUT", "/switches/00000000000000ff/meters/3", {"rate_kbps": 5, "burst_kb": 5})[0]
        == 404
    )


def test_switch_silencieux_donne_502_sans_trace(api):
    call, datapath = api
    datapath.silent = True
    status, body = call("GET", f"/switches/{DPID}/flows")
    assert status == 502 and body == {"code": "TIMEOUT"}


def test_mtls_exige_un_certificat_client_valide(tmp_path):
    subprocess.run(
        ["bash", str(ROOT / "scripts/real/gen-certs.sh"), str(tmp_path)],
        check=True,
        capture_output=True,
    )
    core = Controller(timeout=0.5)
    server = start(
        core,
        (
            str(tmp_path / "controller.crt"),
            str(tmp_path / "controller.key"),
            str(tmp_path / "ca.crt"),
        ),
    )
    port = server.server_address[1]

    def client(cert: bool) -> ssl.SSLContext:
        context = ssl.create_default_context(cafile=str(tmp_path / "ca.crt"))
        if cert:
            context.load_cert_chain(str(tmp_path / "platform.crt"), str(tmp_path / "platform.key"))
        return context

    connection = http.client.HTTPSConnection("localhost", port, context=client(True), timeout=5)
    connection.request("GET", "/health", headers={"authorization": f"Bearer {TOKEN}"})
    assert connection.getresponse().status == 200
    with pytest.raises((ssl.SSLError, ConnectionError, OSError)):
        sans = http.client.HTTPSConnection("localhost", port, context=client(False), timeout=5)
        sans.request("GET", "/health", headers={"authorization": f"Bearer {TOKEN}"})
        sans.getresponse().read()
    server.shutdown()
