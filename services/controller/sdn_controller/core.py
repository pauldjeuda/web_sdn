"""Cœur du contrôleur : registre des switchs, requêtes OpenFlow synchrones, règles voulues."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import threading
from typing import Any

from . import translate
from .translate import InvalidFlow

LOCAL_PORT_MIN = 0xFFFFFF00
LLDP_ETHERTYPE = 0x88CC


class NotConnected(Exception):
    """Le switch demandé n'est pas (ou plus) connecté au contrôleur."""


class OpenFlowFailure(Exception):
    """Le switch a refusé un message ou n'a pas répondu à temps."""


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class SwitchRecord:
    dpid: int
    datapath: Any | None
    connected_at: str | None
    connected: bool = True


@dataclass
class Pending:
    done: threading.Event = field(default_factory=threading.Event)
    replies: list[Any] = field(default_factory=list)
    errors: list[Any] = field(default_factory=list)
    multipart: bool = False


class Controller:
    def __init__(
        self,
        *,
        timeout: float = 5.0,
        state_file: str | None = None,
        links: Callable[[], list[dict[str, Any]]] | None = None,
    ) -> None:
        self.timeout = timeout
        self.started_at = utcnow()
        self.switches: dict[int, SwitchRecord] = {}
        self.specs: dict[int, dict[int, dict[str, Any]]] = {}
        self.meters: dict[int, dict[int, dict[str, int]]] = {}
        self._pending: dict[int, Pending] = {}
        self._lock = threading.RLock()
        self._links = links or (lambda: [])
        self._state_file = Path(state_file) if state_file else None
        self._load()

    # --- persistance des règles voulues (survit à un redémarrage du contrôleur) ---------------
    def _load(self) -> None:
        if not self._state_file or not self._state_file.exists():
            return
        data = json.loads(self._state_file.read_text(encoding="utf-8"))
        self.specs = {
            int(d): {int(c): s for c, s in flows.items()}
            for d, flows in data.get("specs", {}).items()
        }
        self.meters = {
            int(d): {int(m): v for m, v in items.items()}
            for d, items in data.get("meters", {}).items()
        }

    def _save(self) -> None:
        if not self._state_file:
            return
        payload = {"specs": self.specs, "meters": self.meters}
        temporary = self._state_file.with_suffix(".tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(payload, handle)
        temporary.replace(self._state_file)

    # --- cycle de vie des datapaths ------------------------------------------------------------
    def connect(self, datapath: Any) -> None:
        with self._lock:
            self.switches[datapath.id] = SwitchRecord(datapath.id, datapath, utcnow())

    def disconnect(self, datapath: Any) -> None:
        with self._lock:
            record = self.switches.get(datapath.id)
            if record and record.datapath is datapath:
                record.datapath, record.connected = None, False

    def install_baseline(self, datapath: Any) -> None:
        spec = {
            "priority": 0,
            "table_id": 0,
            "match": {},
            "actions": [{"type": "output", "port": "NORMAL"}],
        }
        self._push(datapath, translate.BASELINE_COOKIE, spec)

    def _datapath(self, dpid: int) -> Any:
        with self._lock:
            record = self.switches.get(dpid)
        if record is None or not record.connected or record.datapath is None:
            raise NotConnected(translate.format_dpid(dpid))
        return record.datapath

    # --- messages OpenFlow synchrones ----------------------------------------------------------
    def deliver(self, message: Any, *, error: bool = False) -> None:
        """Appelé par l'application os-ken avec le message OpenFlow reçu (réponse, barrière, erreur)."""
        with self._lock:
            pending = self._pending.get(message.xid)
        if pending is None:
            return
        if error:
            pending.errors.append(message)
            pending.done.set()
            return
        pending.replies.append(message)
        more = getattr(message, "flags", 0) & 1 if pending.multipart else 0
        if not more:
            pending.done.set()

    def _wait(self, xid: int, pending: Pending) -> Pending:
        try:
            if not pending.done.wait(self.timeout):
                raise OpenFlowFailure("TIMEOUT")
        finally:
            with self._lock:
                self._pending.pop(xid, None)
        if pending.errors:
            raise OpenFlowFailure("OPENFLOW_ERROR")
        return pending

    def _register(
        self, datapath: Any, message: Any, *, multipart: bool = False
    ) -> tuple[int, Pending]:
        datapath.set_xid(message)
        pending = Pending(multipart=multipart)
        with self._lock:
            self._pending[message.xid] = pending
        return message.xid, pending

    def multipart(self, datapath: Any, request: Any) -> list[Any]:
        xid, pending = self._register(datapath, request, multipart=True)
        datapath.send_msg(request)
        return self._wait(xid, pending).replies

    def send_checked(self, datapath: Any, messages: list[Any]) -> list[Any]:
        """Envoie des messages puis une barrière ; renvoie les erreurs OpenFlow reçues avant elle."""
        pendings = []
        for message in messages:
            pendings.append(self._register(datapath, message))
        barrier = datapath.ofproto_parser.OFPBarrierRequest(datapath)
        barrier_xid, barrier_pending = self._register(datapath, barrier)
        for message in messages:
            datapath.send_msg(message)
        datapath.send_msg(barrier)
        try:
            if not barrier_pending.done.wait(self.timeout):
                raise OpenFlowFailure("TIMEOUT")
        finally:
            with self._lock:
                self._pending.pop(barrier_xid, None)
                errors = [e for xid, p in pendings for e in p.errors]
                for xid, _ in pendings:
                    self._pending.pop(xid, None)
        return errors

    # --- lecture -------------------------------------------------------------------------------
    def health(self) -> dict[str, Any]:
        return {
            "status": "ok",
            "version": "0.2.0",
            "started_at": self.started_at,
            "openflow": "1.3",
        }

    def _ports_of(self, datapath: Any) -> list[dict[str, Any]]:
        ports: list[dict[str, Any]] = []
        parser = datapath.ofproto_parser
        for reply in self.multipart(datapath, parser.OFPPortDescStatsRequest(datapath, 0)):
            for port in reply.body:
                if port.port_no >= LOCAL_PORT_MIN:
                    continue
                down = bool(port.state & datapath.ofproto.OFPPS_LINK_DOWN)
                down = down or bool(port.config & datapath.ofproto.OFPPC_PORT_DOWN)
                name = port.name.decode() if isinstance(port.name, bytes) else str(port.name)
                ports.append(
                    {
                        "port_no": port.port_no,
                        "name": name.rstrip("\x00"),
                        "mac": port.hw_addr,
                        "state": "down" if down else "up",
                    }
                )
        return ports

    def list_switches(self) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        with self._lock:
            records = list(self.switches.values())
        for record in records:
            ports: list[dict[str, Any]] = []
            if record.connected and record.datapath is not None:
                try:
                    ports = self._ports_of(record.datapath)
                except OpenFlowFailure:
                    ports = []  # switch en cours de déconnexion : ports indisponibles, inventaire conservé
            result.append(
                {
                    "dpid": translate.format_dpid(record.dpid),
                    "connected": record.connected,
                    "connected_at": record.connected_at,
                    "ports": ports,
                }
            )
        return result

    def list_links(self) -> list[dict[str, Any]]:
        return self._links()

    def list_flows(self, dpid: int) -> list[dict[str, Any]]:
        datapath = self._datapath(dpid)
        ofproto, parser = datapath.ofproto, datapath.ofproto_parser
        request = parser.OFPFlowStatsRequest(
            datapath,
            0,
            ofproto.OFPTT_ALL,
            ofproto.OFPP_ANY,
            ofproto.OFPG_ANY,
            0,
            0,
            parser.OFPMatch(),
        )
        flows: list[dict[str, Any]] = []
        known = self.specs.get(dpid, {})
        for reply in self.multipart(datapath, request):
            for stat in reply.body:
                if stat.cookie == 0 and stat.match.get("eth_type") == LLDP_ETHERTYPE:
                    continue  # flux de découverte des liens posé par os-ken : interne au contrôleur
                described = translate.describe_stat(ofproto, stat)
                spec = known.get(stat.cookie)
                # La règle voulue n'est renvoyée que si le switch la porte à l'identique ;
                # sinon la lecture brute révèle l'écart à la réconciliation.
                if spec is not None and translate.fingerprint(
                    datapath, spec
                ) == translate.observed_fingerprint(stat):
                    described["match"], described["actions"] = spec["match"], spec["actions"]
                flows.append(described)
        return flows

    def port_stats(self, dpid: int) -> list[dict[str, Any]]:
        datapath = self._datapath(dpid)
        parser, ofproto = datapath.ofproto_parser, datapath.ofproto
        stats: list[dict[str, Any]] = []
        for reply in self.multipart(
            datapath, parser.OFPPortStatsRequest(datapath, 0, ofproto.OFPP_ANY)
        ):
            for stat in reply.body:
                if stat.port_no >= LOCAL_PORT_MIN:
                    continue
                stats.append(
                    {
                        "port_no": stat.port_no,
                        "rx_packets": stat.rx_packets,
                        "tx_packets": stat.tx_packets,
                        "rx_bytes": stat.rx_bytes,
                        "tx_bytes": stat.tx_bytes,
                        "rx_dropped": stat.rx_dropped,
                        "tx_dropped": stat.tx_dropped,
                        "rx_errors": stat.rx_errors,
                        "tx_errors": stat.tx_errors,
                        "collected_at": utcnow(),
                    }
                )
        return stats

    # --- écriture ------------------------------------------------------------------------------
    def _push(self, datapath: Any, cookie: int, spec: dict[str, Any]) -> None:
        # Remplacement atomique côté plateforme : on retire d'abord toute entrée portant ce cookie
        # (la correspondance a pu changer), puis on installe la nouvelle.
        messages = [
            translate.flow_mod(datapath, cookie, spec, delete=True),
            translate.flow_mod(datapath, cookie, spec),
        ]
        if self.send_checked(datapath, messages):
            raise OpenFlowFailure("OPENFLOW_ERROR")
        with self._lock:
            self.specs.setdefault(datapath.id, {})[cookie] = spec
            self._save()

    def put_flow(self, dpid: int, cookie: int, body: Any) -> None:
        spec = translate.validate_spec(body)
        translate.fingerprint(self._datapath(dpid), spec)  # lève InvalidFlow avant tout envoi
        self._push(self._datapath(dpid), cookie, spec)

    def delete_flow(self, dpid: int, cookie: int) -> None:
        with self._lock:
            self.specs.get(dpid, {}).pop(cookie, None)
            self._save()
        try:
            datapath = self._datapath(dpid)
        except NotConnected:
            return  # idempotent : un switch absent n'a plus de flux
        if self.send_checked(datapath, [translate.flow_mod(datapath, cookie, {}, delete=True)]):
            raise OpenFlowFailure("OPENFLOW_ERROR")

    def put_meter(self, dpid: int, meter_id: int, rate_kbps: int, burst_kb: int) -> None:
        for value in (meter_id, rate_kbps, burst_kb):
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise InvalidFlow("INVALID_METER")
        datapath = self._datapath(dpid)
        ofproto, parser = datapath.ofproto, datapath.ofproto_parser
        band = parser.OFPMeterBandDrop(rate=rate_kbps, burst_size=burst_kb)
        flags = ofproto.OFPMF_KBPS | ofproto.OFPMF_BURST
        known = meter_id in self.meters.get(dpid, {})
        order = (
            [ofproto.OFPMC_MODIFY, ofproto.OFPMC_ADD]
            if known
            else [ofproto.OFPMC_ADD, ofproto.OFPMC_MODIFY]
        )
        for command in order:
            message = parser.OFPMeterMod(datapath, command, flags, meter_id, [band])
            if not self.send_checked(datapath, [message]):
                with self._lock:
                    self.meters.setdefault(dpid, {})[meter_id] = {
                        "rate_kbps": rate_kbps,
                        "burst_kb": burst_kb,
                    }
                    self._save()
                return
        raise OpenFlowFailure("OPENFLOW_ERROR")

    def delete_meter(self, dpid: int, meter_id: int) -> None:
        with self._lock:
            self.meters.get(dpid, {}).pop(meter_id, None)
            self._save()
        try:
            datapath = self._datapath(dpid)
        except NotConnected:
            return
        ofproto, parser = datapath.ofproto, datapath.ofproto_parser
        message = parser.OFPMeterMod(datapath, ofproto.OFPMC_DELETE, 0, meter_id)
        self.send_checked(datapath, [message])  # supprimer un meter absent n'est pas une erreur
