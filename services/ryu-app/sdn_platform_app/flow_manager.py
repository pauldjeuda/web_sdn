"""Pure OpenFlow rule translation helpers shared by the Ryu REST adapter."""


def flow_match(parser, criteria):
    allowed = {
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
    unknown = set(criteria) - allowed
    if unknown:
        raise ValueError("INVALID_MATCH_FIELD")
    return parser.OFPMatch(**criteria)


def build_flow_mod(datapath, cookie, table_id, priority, criteria, actions):
    parser = datapath.ofproto_parser
    ofproto = datapath.ofproto
    match = flow_match(parser, criteria)
    translated = []
    for action in actions:
        if action.get("type") == "drop":
            translated = []
            break
        if action.get("type") == "output":
            port = action["port"]
            output_port = (
                getattr(ofproto, f"OFPP_{port}", port)
                if isinstance(port, str)
                else port
            )
            translated.append(parser.OFPActionOutput(output_port))
    instructions = (
        [parser.OFPInstructionActions(ofproto.OFPIT_APPLY_ACTIONS, translated)]
        if actions and actions[0].get("type") != "drop"
        else []
    )
    return parser.OFPFlowMod(
        datapath=datapath,
        cookie=int(cookie, 16),
        table_id=table_id,
        priority=priority,
        match=match,
        instructions=instructions,
    )
