"""Traduction pure entre le format JSON de la plateforme et les messages OpenFlow 1.3."""

from __future__ import annotations

import json

import ipaddress
import re
from typing import Any

BASELINE_COOKIE = 0x53444E0000000000
COOKIE_MASK = 0xFFFFFFFFFFFFFFFF
COOKIE_TEXT = re.compile(r"^0x[0-9a-fA-F]{16}$")
DPID_TEXT = re.compile(r"^[0-9a-fA-F]{16}$")
ETH_IPV4 = 0x0800
SYMBOLIC_PORTS = {"NORMAL", "CONTROLLER", "FLOOD", "IN_PORT"}
MATCH_FIELDS = {
    "in_port",
    "eth_src",
    "eth_dst",
    "eth_type",
    "vlan_vid",
    "ip_proto",
    "ipv4_src",
    "ipv4_dst",
    "tcp_src",
    "tcp_dst",
    "udp_src",
    "udp_dst",
}
PROTO_OF = {"tcp_src": 6, "tcp_dst": 6, "udp_src": 17, "udp_dst": 17}


class InvalidFlow(ValueError):
    """Règle impossible à traduire en OpenFlow (code HTTP 422)."""


def parse_cookie(text: str) -> int:
    if not COOKIE_TEXT.fullmatch(text):
        raise InvalidFlow("INVALID_COOKIE")
    return int(text, 16)


def format_cookie(value: int) -> str:
    return f"0x{value:016x}"


def parse_dpid(text: str) -> int:
    if not DPID_TEXT.fullmatch(text):
        raise InvalidFlow("INVALID_DPID")
    return int(text, 16)


def format_dpid(value: int) -> str:
    return f"{value:016x}"


def _network(value: str) -> str | tuple[str, str]:
    try:
        network = ipaddress.IPv4Network(value, strict=False)
    except ValueError as error:
        raise InvalidFlow("INVALID_MATCH_VALUE") from error
    if network.prefixlen == 32:
        return str(network.network_address)
    return (str(network.network_address), str(network.netmask))


def match_arguments(criteria: dict[str, Any]) -> dict[str, Any]:
    """Critères de la plateforme -> arguments d'OFPMatch, prérequis OpenFlow compris."""
    unknown = set(criteria) - MATCH_FIELDS
    if unknown:
        raise InvalidFlow("INVALID_MATCH_FIELD")
    args: dict[str, Any] = {}
    protocols = {PROTO_OF[key] for key in criteria if key in PROTO_OF}
    if len(protocols) > 1:
        raise InvalidFlow("CONFLICTING_PROTOCOLS")
    if "ip_proto" in criteria and protocols and criteria["ip_proto"] not in protocols:
        raise InvalidFlow("CONFLICTING_PROTOCOLS")
    needs_ip = bool({"ipv4_src", "ipv4_dst", "ip_proto"} & set(criteria)) or bool(protocols)
    if needs_ip:
        if criteria.get("eth_type", ETH_IPV4) != ETH_IPV4:
            raise InvalidFlow("CONFLICTING_PROTOCOLS")
        args["eth_type"] = ETH_IPV4
    for key, value in criteria.items():
        if key in {"ipv4_src", "ipv4_dst"}:
            args[key] = _network(str(value))
        elif key == "vlan_vid":
            args[key] = int(value) | (0x1000 if int(value) else 0)
        elif key in {"eth_src", "eth_dst"}:
            args[key] = str(value).lower()
        else:
            args[key] = value
    if protocols:
        args["ip_proto"] = next(iter(protocols))
    return args


def build_match(parser: Any, criteria: dict[str, Any]) -> Any:
    return parser.OFPMatch(**match_arguments(criteria))


def build_instructions(ofproto: Any, parser: Any, actions: list[dict[str, Any]]) -> list[Any]:
    """Actions de la plateforme -> instructions OpenFlow 1.3 dans l'ordre normatif."""
    meter: list[Any] = []
    apply_actions: list[Any] = []
    goto: list[Any] = []
    drop = False
    for action in actions:
        kind = action.get("type")
        if kind == "drop":
            drop = True
        elif kind == "output":
            port = action["port"]
            if isinstance(port, str):
                if port not in SYMBOLIC_PORTS:
                    raise InvalidFlow("INVALID_PORT")
                number = getattr(ofproto, f"OFPP_{port}")
            else:
                number = int(port)
            max_len = ofproto.OFPCML_NO_BUFFER if port == "CONTROLLER" else 0
            apply_actions.append(parser.OFPActionOutput(number, max_len))
        elif kind == "set_queue":
            apply_actions.append(parser.OFPActionSetQueue(int(action["queue_id"])))
        elif kind == "meter":
            meter.append(parser.OFPInstructionMeter(int(action["meter_id"]), ofproto.OFPIT_METER))
        elif kind == "goto_table":
            goto.append(parser.OFPInstructionGotoTable(int(action["table_id"])))
        else:
            raise InvalidFlow("INVALID_ACTION")
    if drop and (apply_actions or goto):
        raise InvalidFlow(
            "DROP_WITH_OTHER_ACTIONS"
        )  # un drop n'a de sens que seul (éventuellement mesuré)
    instructions: list[Any] = [*meter]
    if apply_actions:
        instructions.append(
            parser.OFPInstructionActions(ofproto.OFPIT_APPLY_ACTIONS, apply_actions)
        )
    return [*instructions, *goto]


def flow_mod(datapath: Any, cookie: int, spec: dict[str, Any], *, delete: bool = False) -> Any:
    ofproto, parser = datapath.ofproto, datapath.ofproto_parser
    if delete:
        return parser.OFPFlowMod(
            datapath=datapath,
            cookie=cookie,
            cookie_mask=COOKIE_MASK,
            table_id=ofproto.OFPTT_ALL,
            command=ofproto.OFPFC_DELETE,
            out_port=ofproto.OFPP_ANY,
            out_group=ofproto.OFPG_ANY,
            match=parser.OFPMatch(),
        )
    return parser.OFPFlowMod(
        datapath=datapath,
        cookie=cookie,
        cookie_mask=0,
        table_id=int(spec["table_id"]),
        command=ofproto.OFPFC_ADD,
        priority=int(spec["priority"]),
        match=build_match(parser, dict(spec["match"])),
        instructions=build_instructions(ofproto, parser, list(spec["actions"])),
    )


def validate_spec(spec: Any) -> dict[str, Any]:
    if not isinstance(spec, dict):
        raise InvalidFlow("INVALID_FLOW")
    priority, table_id = spec.get("priority"), spec.get("table_id", 0)
    for value, upper in ((priority, 65535), (table_id, 254)):
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= upper:
            raise InvalidFlow("INVALID_FLOW")
    if not isinstance(spec.get("match"), dict) or not isinstance(spec.get("actions"), list):
        raise InvalidFlow("INVALID_FLOW")
    return {
        "priority": priority,
        "table_id": table_id,
        "match": spec["match"],
        "actions": spec["actions"],
    }


def fingerprint(datapath: Any, spec: dict[str, Any]) -> tuple[Any, ...]:
    """Empreinte comparable d'une règle voulue (priorité, table, correspondance, instructions)."""
    ofproto, parser = datapath.ofproto, datapath.ofproto_parser
    return (
        spec["priority"],
        spec["table_id"],
        _canonical(build_match(parser, dict(spec["match"])).to_jsondict()),
        _canonical(
            [i.to_jsondict() for i in build_instructions(ofproto, parser, list(spec["actions"]))]
        ),
    )


def observed_fingerprint(stat: Any) -> tuple[Any, ...]:
    return (
        stat.priority,
        stat.table_id,
        _canonical(stat.match.to_jsondict()),
        _canonical([i.to_jsondict() for i in stat.instructions]),
    )


def _canonical(value: Any) -> str:
    def strip(item: Any) -> Any:
        if isinstance(item, dict):
            cleaned = {
                key: strip(val)
                for key, val in sorted(item.items())
                if key not in {"len", "length", "pad", "pad0", "pad1", "pad2"}
            }
            # Un commutateur réel renvoie les champs de correspondance dans SON ordre : l'ordre n'a pas de sens.
            if isinstance(cleaned.get("oxm_fields"), list):
                cleaned["oxm_fields"] = sorted(
                    cleaned["oxm_fields"], key=lambda field: json.dumps(field, sort_keys=True)
                )
            return cleaned
        if isinstance(item, list):
            return [strip(val) for val in item]
        return item

    return json.dumps(strip(value), sort_keys=True)


def describe_stat(ofproto: Any, stat: Any) -> dict[str, Any]:
    """Flux observé -> format de la plateforme (utilisé quand aucune règle voulue n'est connue)."""
    match: dict[str, Any] = {}
    for key, value in stat.match.items():
        if key == "vlan_vid":
            match[key] = int(value) & 0x0FFF
        elif isinstance(value, tuple):
            match[key] = _cidr(value)
        else:
            match[key] = value
    if {"ipv4_src", "ipv4_dst", "ip_proto"} & set(match) and match.get("eth_type") == ETH_IPV4:
        del match["eth_type"]
    if "ip_proto" in match and any(PROTO_OF.get(key) == match["ip_proto"] for key in match):
        del match["ip_proto"]
    actions: list[dict[str, Any]] = []
    for instruction in stat.instructions:
        name = type(instruction).__name__
        if name == "OFPInstructionMeter":
            actions.append({"type": "meter", "meter_id": instruction.meter_id})
        elif name == "OFPInstructionActions":
            for action in instruction.actions:
                actions.append(_describe_action(ofproto, action))
        elif name == "OFPInstructionGotoTable":
            actions.append({"type": "goto_table", "table_id": instruction.table_id})
    if not any(item["type"] != "meter" for item in actions):
        actions.append({"type": "drop"})
    return {
        "cookie": format_cookie(stat.cookie),
        "table_id": stat.table_id,
        "priority": stat.priority,
        "match": match,
        "actions": actions,
        "packet_count": stat.packet_count,
        "byte_count": stat.byte_count,
        "duration_sec": stat.duration_sec,
    }


def _cidr(value: tuple[str, str]) -> str:
    return str(ipaddress.IPv4Network(f"{value[0]}/{value[1]}", strict=False))


def _describe_action(ofproto: Any, action: Any) -> dict[str, Any]:
    name = type(action).__name__
    if name == "OFPActionOutput":
        symbolic = {
            ofproto.OFPP_NORMAL: "NORMAL",
            ofproto.OFPP_CONTROLLER: "CONTROLLER",
            ofproto.OFPP_FLOOD: "FLOOD",
            ofproto.OFPP_IN_PORT: "IN_PORT",
        }
        return {"type": "output", "port": symbolic.get(action.port, action.port)}
    if name == "OFPActionSetQueue":
        return {"type": "set_queue", "queue_id": action.queue_id}
    return {"type": name}
