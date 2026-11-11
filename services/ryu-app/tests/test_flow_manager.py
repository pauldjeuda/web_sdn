from sdn_platform_app.flow_manager import build_flow_mod


class FakeOfproto:
    OFPIT_APPLY_ACTIONS = 4
    OFPP_NORMAL = 0xFFFFFFFA


class FakeParser:
    def OFPMatch(self, **match):
        return {"match": match}

    def OFPActionOutput(self, port):
        return {"output": port}

    def OFPInstructionActions(self, instruction_type, actions):
        return {"instruction": instruction_type, "actions": actions}

    def OFPFlowMod(self, **kwargs):
        return kwargs


class FakeDatapath:
    ofproto = FakeOfproto()
    ofproto_parser = FakeParser()


def test_build_flow_mod_preserves_cookie_match_and_output():
    message = build_flow_mod(
        FakeDatapath(),
        "0x53444e0000000001",
        0,
        301,
        {"eth_type": 2048},
        [{"type": "output", "port": "NORMAL"}],
    )
    assert message["cookie"] == 0x53444E0000000001
    assert message["match"] == {"match": {"eth_type": 2048}}
    assert message["instructions"][0]["actions"][0]["output"] == FakeOfproto.OFPP_NORMAL


def test_drop_rule_has_no_actions_instruction():
    message = build_flow_mod(
        FakeDatapath(),
        "0x53444e0000000002",
        0,
        600,
        {"eth_src": "02:00:00:00:00:01"},
        [{"type": "drop"}],
    )
    assert message["instructions"] == []
