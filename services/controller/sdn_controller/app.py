"""Application os-ken : relie les événements OpenFlow au cœur et publie l'API HTTP."""

from __future__ import annotations

import logging
import threading
from typing import Any

from os_ken.base import app_manager
from os_ken.controller import ofp_event
from os_ken.controller.handler import (
    CONFIG_DISPATCHER,
    DEAD_DISPATCHER,
    MAIN_DISPATCHER,
    set_ev_cls,
)
from os_ken.ofproto import ofproto_v1_3
from os_ken.topology import api as topology_api

from .config import load_config
from .core import Controller
from .rest import build_server
from .translate import format_dpid

LOG = logging.getLogger("sdn_controller.app")
REPLIES = (
    ofp_event.EventOFPFlowStatsReply,
    ofp_event.EventOFPPortStatsReply,
    ofp_event.EventOFPPortDescStatsReply,
    ofp_event.EventOFPBarrierReply,
)


class SdnControllerApp(app_manager.OSKenApp):
    OFP_VERSIONS = [ofproto_v1_3.OFP_VERSION]

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.settings = load_config()
        self.core = Controller(
            timeout=self.settings.request_timeout,
            state_file=self.settings.state_file,
            links=self._links,
        )
        self._server: Any = None

    def start(self) -> Any:
        thread = super().start()
        server = build_server(
            self.core,
            self.settings.token,
            self.settings.rest_host,
            self.settings.rest_port,
            self.settings.tls,
        )
        self._server = server
        threading.Thread(target=server.serve_forever, name="sdn-rest", daemon=True).start()
        LOG.info(
            "API de contrôle sur %s:%s (mTLS=%s)",
            self.settings.rest_host,
            self.settings.rest_port,
            bool(self.settings.tls),
        )
        return thread

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
        super().stop()

    def _links(self) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        seen: set[tuple[int, int]] = set()
        for link in topology_api.get_link(self):
            key = tuple(sorted((link.src.dpid, link.dst.dpid)))
            if (link.src.dpid, link.dst.dpid) in seen or key == (link.src.dpid, link.src.dpid):
                continue
            seen.add((link.src.dpid, link.dst.dpid))
            seen.add((link.dst.dpid, link.src.dpid))
            result.append(
                {
                    "src": {"dpid": format_dpid(link.src.dpid), "port_no": link.src.port_no},
                    "dst": {"dpid": format_dpid(link.dst.dpid), "port_no": link.dst.port_no},
                    "state": "up",
                }
            )
        return result

    @set_ev_cls(ofp_event.EventOFPStateChange, [MAIN_DISPATCHER, DEAD_DISPATCHER])
    def _state_change(self, event: Any) -> None:
        datapath = event.datapath
        if datapath is None:
            return
        if event.state == MAIN_DISPATCHER:
            LOG.info("switch connecté : %s", format_dpid(datapath.id))
            self.core.connect(datapath)
            # Les échanges avec le switch attendent des réponses traitées par CETTE boucle d'événements :
            # les lancer ici provoquerait un interblocage. On les confie à un fil dédié.
            threading.Thread(
                target=self._initialise, args=(datapath,), name="sdn-init", daemon=True
            ).start()
        else:
            LOG.info("switch déconnecté : %s", format_dpid(datapath.id))
            self.core.disconnect(datapath)

    def _initialise(self, datapath: Any) -> None:
        try:
            self.core.install_baseline(datapath)
        except Exception:  # noqa: BLE001
            LOG.exception("flux de base non installé sur %s", format_dpid(datapath.id))

    @set_ev_cls(ofp_event.EventOFPSwitchFeatures, CONFIG_DISPATCHER)
    def _features(self, event: Any) -> None:
        LOG.debug("caractéristiques reçues de %s", format_dpid(event.msg.datapath.id))

    @set_ev_cls(ofp_event.EventOFPErrorMsg, [MAIN_DISPATCHER])
    def _error(self, event: Any) -> None:
        LOG.warning("erreur OpenFlow type=%s code=%s", event.msg.type, event.msg.code)
        self.core.deliver(event.msg, error=True)

    def _reply(self, event: Any) -> None:
        self.core.deliver(event.msg)


for _reply_class in REPLIES:
    set_ev_cls(_reply_class, MAIN_DISPATCHER)(SdnControllerApp._reply)  # noqa: SLF001
