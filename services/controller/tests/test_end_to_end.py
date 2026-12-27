"""Bout en bout : vrai processus os-ken + faux switch parlant OpenFlow 1.3 sur TCP."""

import http.client
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import threading
import time

import pytest
from os_ken.ofproto import ofproto_v1_3, ofproto_v1_3_parser as parser


TOKEN = "jeton-de-test-0123456789"
DPID = 0xABC
COOKIE = "0x53444e0000000042"


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


OFPT = {
    "hello": 0,
    "error": 1,
    "echo_req": 2,
    "echo_rep": 3,
    "features_req": 5,
    "features_rep": 6,
    "flow_mod": 14,
    "mp_req": 18,
    "mp_rep": 19,
    "barrier_req": 20,
    "barrier_rep": 21,
    "meter_mod": 29,
}
PORTS = [(1, b"v1", 0, 0), (2, b"p-s1-s2", 0, 0)]


def frame(kind: str, xid: int, body: bytes = b"") -> bytes:
    return struct.pack("!BBHI", 4, OFPT[kind], 8 + len(body), xid) + body


class WireSwitch(threading.Thread):
    """Switch minimal parlant OpenFlow 1.3 sur TCP : les octets sont encodés/décodés à la main."""

    def __init__(self, port: int) -> None:
        super().__init__(daemon=True)
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=10)
        self.flows: dict[int, dict] = {}
        self.meters: dict[int, tuple[int, int]] = {}
        self.connected = threading.Event()
        self.stop = False

    def read(self):
        header = self.sock.recv(8, socket.MSG_WAITALL)
        if len(header) < 8:
            return None
        _version, kind, length, xid = struct.unpack("!BBHI", header)
        return kind, xid, (self.sock.recv(length - 8, socket.MSG_WAITALL) if length > 8 else b"")

    def run(self) -> None:
        self.sock.sendall(frame("hello", 1))
        while not self.stop:
            try:
                message = self.read()
            except OSError:
                return
            if message is None:
                return
            kind, xid, body = message
            if kind == OFPT["features_req"]:
                self.sock.sendall(
                    frame("features_rep", xid, struct.pack("!QIBBHII", DPID, 256, 254, 0, 0, 0, 0))
                )
                self.connected.set()
            elif kind == OFPT["echo_req"]:
                self.sock.sendall(frame("echo_rep", xid, body))
            elif kind == OFPT["flow_mod"]:
                self.flow_mod(body)
            elif kind == OFPT["meter_mod"]:
                self.meter_mod(xid, body)
            elif kind == OFPT["barrier_req"]:
                self.sock.sendall(frame("barrier_rep", xid))
            elif kind == OFPT["mp_req"]:
                self.multipart(xid, body)

    def flow_mod(self, body: bytes) -> None:
        buffer = b"\0" * 8 + body  # offsets de la spécification, en-tête compris
        cookie, mask, table, command, _idle, _hard, priority = struct.unpack_from(
            "!QQBBHHH", buffer, 8
        )
        if command == ofproto_v1_3.OFPFC_DELETE:
            self.flows = {c: f for c, f in self.flows.items() if (c & mask) != cookie}
            return
        match = parser.OFPMatch.parser(buffer, 48)
        offset = 48 + (match.length + 7) // 8 * 8
        instructions = []
        while offset < len(buffer):
            instruction = parser.OFPInstruction.parser(buffer, offset)
            instructions.append(instruction)
            offset += instruction.len
        self.flows[cookie] = {
            "table": table,
            "priority": priority,
            "match": match,
            "instructions": instructions,
        }

    def meter_mod(self, xid: int, body: bytes) -> None:
        command, _flags, meter_id = struct.unpack_from("!HHI", body, 0)
        if command == ofproto_v1_3.OFPMC_DELETE:
            self.meters.pop(meter_id, None)
        else:
            _type, _length, rate, burst = struct.unpack_from("!HHII", body, 8)
            self.meters[meter_id] = (rate, burst)

    def multipart(self, xid: int, body: bytes) -> None:
        kind = struct.unpack_from("!H", body, 0)[0]
        if kind == ofproto_v1_3.OFPMP_FLOW:
            payload = b""
            for cookie, flow in self.flows.items():
                match = bytearray(b"\0" * 4096)
                length = flow["match"].serialize(match, 0)
                match_bytes = bytes(match[: (length + 7) // 8 * 8])
                instructions = b""
                for instruction in flow["instructions"]:
                    buffer = bytearray(b"\0" * 512)
                    instruction.serialize(buffer, 0)
                    instructions += bytes(buffer[: instruction.len])
                size = 48 + len(match_bytes) + len(instructions)
                payload += struct.pack(
                    "!HBxIIHHHH4xQQQ",
                    size,
                    flow["table"],
                    5,
                    0,
                    flow["priority"],
                    0,
                    0,
                    0,
                    cookie,
                    3,
                    300,
                )
                payload += match_bytes + instructions
        elif kind == ofproto_v1_3.OFPMP_PORT_DESC:
            payload = b"".join(
                struct.pack(
                    "!I4x6s2x16sIIIIIIII",
                    number,
                    bytes.fromhex("0200000000%02x" % number),
                    name,
                    config,
                    state,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                )
                for number, name, config, state in PORTS
            )
        elif kind == ofproto_v1_3.OFPMP_PORT_STATS:
            payload = b"".join(
                struct.pack("!I4x12Q2I", number, 10, 20, 1000, 2000, 1, 2, 3, 4, 0, 0, 0, 0, 5, 6)
                for number, *_ in PORTS
            )
        else:
            return
        self.sock.sendall(frame("mp_rep", xid, struct.pack("!HH4x", kind, 0) + payload))


@pytest.fixture
def stack(tmp_path):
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
        cwd=Path(__file__).resolve().parents[1],
        stdout=(tmp_path / "controleur.log").open("w"),
        stderr=subprocess.STDOUT,
    )
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", ofp), timeout=0.2).close()
            break
        except OSError:
            time.sleep(0.1)
    switch = WireSwitch(ofp)
    switch.start()
    assert switch.connected.wait(10), "le switch n'a pas terminé la poignée de main"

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

    for _ in range(100):  # attendre l'enregistrement du datapath côté contrôleur
        if call("GET", "/switches")[1]:
            break
        time.sleep(0.1)
    yield call, switch
    switch.stop = True
    process.terminate()
    process.wait(10)
    assert "Traceback" not in (tmp_path / "controleur.log").read_text(), (
        "le contrôleur a journalisé une exception"
    )


def test_flux_de_bout_en_bout_via_le_vrai_gestionnaire_os_ken(stack):
    call, switch = stack
    dpid = f"{DPID:016x}"
    status, switches = call("GET", "/switches")
    assert status == 200 and switches[0]["dpid"] == dpid and switches[0]["connected"] is True
    assert [p["name"] for p in switches[0]["ports"]] == ["v1", "p-s1-s2"]

    flows = call("GET", f"/switches/{dpid}/flows")[1]
    assert [f["cookie"] for f in flows] == [
        "0x53444e0000000000"
    ]  # flux de base NORMAL installé au raccordement

    rule = {
        "table_id": 0,
        "priority": 150,
        "match": {"in_port": 1, "tcp_dst": 22},
        "actions": [{"type": "meter", "meter_id": 1}, {"type": "output", "port": 2}],
    }
    assert call("PUT", f"/switches/{dpid}/meters/1", {"rate_kbps": 1000, "burst_kb": 100})[0] == 200
    assert call("PUT", f"/switches/{dpid}/flows/{COOKIE}", rule)[0] == 200
    observed = {f["cookie"]: f for f in call("GET", f"/switches/{dpid}/flows")[1]}[COOKIE]
    assert observed["match"] == rule["match"] and observed["actions"] == rule["actions"]
    assert (
        int(COOKIE, 16) in switch.flows
    )  # le message est bien arrivé sur le fil, encodé en OpenFlow

    switch.flows[int(COOKIE, 16)]["priority"] = 151  # dérive hors plateforme
    assert {f["cookie"]: f for f in call("GET", f"/switches/{dpid}/flows")[1]}[COOKIE][
        "priority"
    ] == 151

    assert call("DELETE", f"/switches/{dpid}/flows/{COOKIE}")[0] == 204
    assert COOKIE not in [f["cookie"] for f in call("GET", f"/switches/{dpid}/flows")[1]]
    assert call("GET", f"/switches/{dpid}/stats/ports")[1][0]["rx_bytes"] == 1000
    assert ofproto_v1_3.OFP_VERSION == 4
