import pytest

from sdn_controller.core import Controller, NotConnected, OpenFlowFailure
from sdn_controller.translate import BASELINE_COOKIE, InvalidFlow, format_cookie

from .fake_switch import FakeDatapath

COOKIE = 0x53444E0000000007
RULE = {
    "table_id": 0,
    "priority": 200,
    "match": {"in_port": 1, "tcp_dst": 22},
    "actions": [{"type": "drop"}],
}


@pytest.fixture
def setup():
    core = Controller(timeout=0.5)
    datapath = FakeDatapath(1, core)
    core.connect(datapath)
    core.install_baseline(datapath)
    return core, datapath


def test_connexion_installe_le_flux_de_base_normal(setup):
    core, _ = setup
    flows = core.list_flows(1)
    assert [(f["cookie"], f["priority"], f["actions"]) for f in flows] == [
        (format_cookie(BASELINE_COOKIE), 0, [{"type": "output", "port": "NORMAL"}])
    ]
    assert core.list_switches()[0]["connected"] is True


def test_flux_applique_idempotent_et_relu_a_l_identique(setup):
    core, datapath = setup
    core.put_flow(1, COOKIE, RULE)
    core.put_flow(1, COOKIE, RULE)
    assert len(datapath.flows) == 2  # base + règle, pas de doublon
    observed = {f["cookie"]: f for f in core.list_flows(1)}[format_cookie(COOKIE)]
    assert observed["match"] == RULE["match"] and observed["actions"] == RULE["actions"]
    assert observed["priority"] == 200 and observed["packet_count"] == 3


def test_modification_remplace_l_ancienne_correspondance(setup):
    core, datapath = setup
    core.put_flow(1, COOKIE, RULE)
    core.put_flow(1, COOKIE, {**RULE, "match": {"in_port": 2}})
    assert len(datapath.flows) == 2
    observed = {f["cookie"]: f for f in core.list_flows(1)}[format_cookie(COOKIE)]
    assert observed["match"] == {"in_port": 2}


def test_flux_modifie_hors_plateforme_est_relu_tel_quel(setup):
    core, datapath = setup
    core.put_flow(1, COOKIE, RULE)
    datapath.flows[COOKIE].priority = 201  # dérive : quelqu'un a changé la priorité sur le switch
    observed = {f["cookie"]: f for f in core.list_flows(1)}[format_cookie(COOKIE)]
    assert observed["priority"] == 201
    datapath.flows[COOKIE].match = datapath.ofproto_parser.OFPMatch(in_port=9)
    observed = {f["cookie"]: f for f in core.list_flows(1)}[format_cookie(COOKIE)]
    assert observed["match"] == {
        "in_port": 9
    }  # la valeur voulue n'est PAS renvoyée : l'écart est visible


def test_suppression_idempotente_et_switch_absent(setup):
    core, datapath = setup
    core.put_flow(1, COOKIE, RULE)
    core.delete_flow(1, COOKIE)
    core.delete_flow(1, COOKIE)
    assert COOKIE not in datapath.flows and BASELINE_COOKIE in datapath.flows
    core.delete_flow(99, COOKIE)  # switch inconnu : rien à faire
    with pytest.raises(NotConnected):
        core.list_flows(99)
    with pytest.raises(NotConnected):
        core.put_flow(99, COOKIE, RULE)


def test_regle_invalide_n_envoie_rien(setup):
    core, datapath = setup
    sent = len(datapath.sent)
    for body in (
        {"priority": 1, "match": {"x": 1}, "actions": []},
        {"priority": -1, "match": {}, "actions": []},
        {"priority": True, "match": {}, "actions": []},
        "texte",
        None,
    ):
        with pytest.raises(InvalidFlow):
            core.put_flow(1, COOKIE, body)
    assert len(datapath.sent) == sent


def test_switch_deconnecte_est_signale_non_connecte(setup):
    core, datapath = setup
    core.disconnect(datapath)
    switch = core.list_switches()[0]
    assert switch["connected"] is False and switch["ports"] == []
    with pytest.raises(NotConnected):
        core.list_flows(1)


def test_ports_sans_port_local_et_etat(setup):
    core, _ = setup
    ports = core.list_switches()[0]["ports"]
    assert [(p["port_no"], p["name"], p["state"]) for p in ports] == [
        (1, "v1", "up"),
        (2, "p-s1-s2", "down"),
    ]
    stats = core.port_stats(1)
    assert [s["port_no"] for s in stats] == [1, 2] and stats[0]["rx_bytes"] == 1000


def test_meter_ajout_modification_suppression(setup):
    core, datapath = setup
    core.put_meter(1, 5, 1000, 100)
    core.put_meter(1, 5, 2000, 100)
    assert datapath.meters[5].bands[0].rate == 2000
    core.delete_meter(1, 5)
    core.delete_meter(1, 5)
    assert 5 not in datapath.meters
    for bad in (0, True, "1"):
        with pytest.raises(InvalidFlow):
            core.put_meter(1, 5, bad, 100)


def test_meter_existant_apres_redemarrage_bascule_en_modification(setup):
    core, datapath = setup
    core.put_meter(1, 5, 1000, 100)
    fresh = Controller(timeout=0.5)  # mémoire vide, le switch garde le meter
    datapath.controller = fresh
    fresh.connect(datapath)
    fresh.install_baseline(datapath)
    fresh.put_meter(1, 5, 3000, 100)
    assert datapath.meters[5].bands[0].rate == 3000


def test_switch_muet_provoque_un_delai_depasse(setup):
    core, datapath = setup
    datapath.silent = True
    with pytest.raises(OpenFlowFailure):
        core.list_flows(1)
    with pytest.raises(OpenFlowFailure):
        core.put_flow(1, COOKIE, RULE)


def test_regles_voulues_persistees_et_rechargees(tmp_path):
    state = tmp_path / "state.json"
    core = Controller(timeout=0.5, state_file=str(state))
    datapath = FakeDatapath(1, core)
    core.connect(datapath)
    core.put_flow(1, COOKIE, RULE)
    core.put_meter(1, 5, 1000, 100)
    assert oct(state.stat().st_mode & 0o777) == "0o600"
    reloaded = Controller(timeout=0.5, state_file=str(state))
    assert (
        reloaded.specs[1][COOKIE]["match"] == RULE["match"]
        and reloaded.meters[1][5]["rate_kbps"] == 1000
    )
