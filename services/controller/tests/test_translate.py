import pytest
from os_ken.ofproto import ofproto_v1_3, ofproto_v1_3_parser

from sdn_controller import translate
from sdn_controller.translate import InvalidFlow

from .fake_switch import FakeDatapath


def args(criteria):
    return translate.match_arguments(criteria)


def test_prerequis_openflow_ajoutes_pour_tcp_et_ipv4():
    assert args({"tcp_dst": 22, "ipv4_src": "10.0.0.5"}) == {
        "tcp_dst": 22,
        "ipv4_src": "10.0.0.5",
        "eth_type": 0x0800,
        "ip_proto": 6,
    }
    assert args({"ipv4_dst": "10.0.0.0/24"})["ipv4_dst"] == ("10.0.0.0", "255.255.255.0")
    assert args({"udp_src": 53})["ip_proto"] == 17


@pytest.mark.parametrize(
    "criteria",
    [
        {"tcp_dst": 22, "udp_dst": 53},
        {"tcp_dst": 22, "ip_proto": 17},
        {"ipv4_src": "1.1.1.1", "eth_type": 0x0806},
        {"bogus": 1},
        {"ipv4_src": "pas-une-adresse"},
    ],
)
def test_criteres_incoherents_refuses(criteria):
    with pytest.raises(InvalidFlow):
        args(criteria)


def test_vlan_et_mac_normalises():
    assert args({"vlan_vid": 10, "eth_src": "AA:BB:CC:DD:EE:FF"}) == {
        "vlan_vid": 0x100A,
        "eth_src": "aa:bb:cc:dd:ee:ff",
    }
    assert args({"vlan_vid": 0})["vlan_vid"] == 0


def test_instructions_dans_l_ordre_normatif():
    parser = ofproto_v1_3_parser
    instructions = translate.build_instructions(
        ofproto_v1_3,
        parser,
        [
            {"type": "output", "port": 3},
            {"type": "meter", "meter_id": 2},
            {"type": "goto_table", "table_id": 1},
        ],
    )
    assert [type(i).__name__ for i in instructions] == [
        "OFPInstructionMeter",
        "OFPInstructionActions",
        "OFPInstructionGotoTable",
    ]


def test_drop_sans_action_et_ports_symboliques():
    parser = ofproto_v1_3_parser
    assert translate.build_instructions(ofproto_v1_3, parser, [{"type": "drop"}]) == []
    metered = translate.build_instructions(
        ofproto_v1_3, parser, [{"type": "meter", "meter_id": 1}, {"type": "drop"}]
    )
    assert [type(i).__name__ for i in metered] == ["OFPInstructionMeter"]
    with pytest.raises(InvalidFlow):
        translate.build_instructions(
            ofproto_v1_3, parser, [{"type": "drop"}, {"type": "output", "port": 1}]
        )
    with pytest.raises(InvalidFlow):
        translate.build_instructions(ofproto_v1_3, parser, [{"type": "output", "port": "AILLEURS"}])
    out = translate.build_instructions(ofproto_v1_3, parser, [{"type": "output", "port": "NORMAL"}])
    assert out[0].actions[0].port == ofproto_v1_3.OFPP_NORMAL


def test_cookie_et_dpid_stricts():
    assert translate.parse_cookie("0x53444E0000000001") == 0x53444E0000000001
    assert translate.format_cookie(0x53444E0000000001) == "0x53444e0000000001"
    for bad in ("53444e", "0x12", "0xZZ44e0000000001"):
        with pytest.raises(InvalidFlow):
            translate.parse_cookie(bad)
    with pytest.raises(InvalidFlow):
        translate.parse_dpid("1")


def test_aller_retour_message_serialisable():
    datapath = FakeDatapath(1)
    spec = {
        "priority": 100,
        "table_id": 0,
        "match": {"in_port": 1, "tcp_dst": 80},
        "actions": [{"type": "meter", "meter_id": 1}, {"type": "output", "port": 2}],
    }
    message = translate.flow_mod(datapath, 0x53444E0000000009, spec)
    message.xid = 1
    message.serialize()
    assert message.priority == 100 and message.cookie == 0x53444E0000000009
    assert translate.fingerprint(datapath, spec) == translate.fingerprint(datapath, dict(spec))


def test_empreinte_insensible_a_l_ordre_des_champs_de_correspondance():
    """Un vrai commutateur renvoie les champs dans son ordre : l'empreinte observée doit rester égale à la voulue."""
    from types import SimpleNamespace

    datapath = FakeDatapath(1)
    spec = {
        "priority": 300,
        "table_id": 0,
        "match": {"ipv4_src": "10.77.0.1", "tcp_dst": 4101},
        "actions": [{"type": "drop"}],
    }
    wanted = translate.fingerprint(datapath, spec)
    parser = datapath.ofproto_parser
    reordered = parser.OFPMatch(tcp_dst=4101, ip_proto=6, eth_type=0x0800, ipv4_src="10.77.0.1")
    stat = SimpleNamespace(priority=300, table_id=0, match=reordered, instructions=[])
    assert translate.observed_fingerprint(stat) == wanted
