"""Datapath factice : utilise les vrais messages os-ken (sérialisés) et émule un switch OpenFlow 1.3."""

from __future__ import annotations

from typing import Any

from os_ken.ofproto import ofproto_v1_3, ofproto_v1_3_parser


class FakeDatapath:
    ofproto = ofproto_v1_3
    ofproto_parser = ofproto_v1_3_parser

    def __init__(self, dpid: int, controller: Any = None) -> None:
        self.id = dpid
        self.controller = controller
        self.xid = 0
        self.sent: list[Any] = []
        self.flows: dict[int, Any] = {}
        self.meters: dict[int, Any] = {}
        self.reject_meter_add = False
        self.silent = False
        self.ports = [
            ofproto_v1_3_parser.OFPPort(1, "00:00:00:00:00:01", b"v1", 0, 0, 0, 0, 0, 0, 0, 0),
            ofproto_v1_3_parser.OFPPort(2, "00:00:00:00:00:02", b"p-s1-s2", 0, 1, 0, 0, 0, 0, 0, 0),
            ofproto_v1_3_parser.OFPPort(
                0xFFFFFFFE, "00:00:00:00:00:99", b"s1", 0, 0, 0, 0, 0, 0, 0, 0
            ),
        ]

    def set_xid(self, message: Any) -> None:
        self.xid += 1
        message.xid = self.xid

    def send_msg(self, message: Any) -> None:
        message.serialize()  # prouve que le message est encodable en OpenFlow 1.3
        self.sent.append(message)
        if self.silent:
            return
        parser, ofproto = self.ofproto_parser, self.ofproto
        if isinstance(message, parser.OFPFlowMod):
            if message.command == ofproto.OFPFC_DELETE:
                self.flows = {
                    c: m
                    for c, m in self.flows.items()
                    if (c & message.cookie_mask) != message.cookie
                }
            else:
                self.flows[message.cookie] = message
        elif isinstance(message, parser.OFPMeterMod):
            self._meter(message)
        elif isinstance(message, parser.OFPBarrierRequest):
            reply = parser.OFPBarrierReply(self)
            reply.xid = message.xid
            self.controller.deliver(reply)
        elif isinstance(message, parser.OFPFlowStatsRequest):
            stats = [
                parser.OFPFlowStats(
                    table_id=m.table_id,
                    duration_sec=7,
                    duration_nsec=0,
                    priority=m.priority,
                    idle_timeout=0,
                    hard_timeout=0,
                    flags=0,
                    cookie=m.cookie,
                    packet_count=3,
                    byte_count=300,
                    match=m.match,
                    instructions=m.instructions,
                )
                for m in self.flows.values()
            ]
            self._reply(parser.OFPFlowStatsReply(self, body=stats, flags=0), message)
        elif isinstance(message, parser.OFPPortDescStatsRequest):
            self._reply(parser.OFPPortDescStatsReply(self, body=self.ports, flags=0), message)
        elif isinstance(message, parser.OFPPortStatsRequest):
            stats = [
                parser.OFPPortStats(p.port_no, 10, 20, 1000, 2000, 1, 2, 3, 4, 0, 0, 0, 0, 5, 6)
                for p in self.ports
            ]
            self._reply(parser.OFPPortStatsReply(self, body=stats, flags=0), message)

    def _meter(self, message: Any) -> None:
        ofproto, parser = self.ofproto, self.ofproto_parser
        error = None
        if message.command == ofproto.OFPMC_ADD:
            if message.meter_id in self.meters or self.reject_meter_add:
                error = ofproto.OFPMMFC_METER_EXISTS
            else:
                self.meters[message.meter_id] = message
        elif message.command == ofproto.OFPMC_MODIFY:
            if message.meter_id not in self.meters:
                error = ofproto.OFPMMFC_UNKNOWN_METER
            else:
                self.meters[message.meter_id] = message
        else:
            self.meters.pop(message.meter_id, None)
        if error is not None:
            reply = parser.OFPErrorMsg(self, ofproto.OFPET_METER_MOD_FAILED, error, b"")
            reply.xid = message.xid
            self.controller.deliver(reply, error=True)

    def _reply(self, reply: Any, request: Any) -> None:
        reply.xid = request.xid
        self.controller.deliver(reply)
