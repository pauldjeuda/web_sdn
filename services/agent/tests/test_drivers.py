from sdn_agent.drivers.ovs_driver import OvsDriver
from sdn_agent.drivers.runner import Result
from sdn_agent.drivers.libvirt_driver import LibvirtDriver, build_domain_xml
from sdn_agent.validator import validate_vm


class FakeRunner:
    def __init__(self):
        self.calls: list[list[str]] = []

    def run(self, argv: list[str], timeout: float = 30.0) -> Result:
        self.calls.append(argv)
        return Result(0, "", "")


def test_bridge_commands_are_argv_and_secure():
    runner = FakeRunner()
    OvsDriver(runner).put_bridge("br-int", "tcp:10.0.0.2:6653")
    assert runner.calls == [
        [
            "ovs-vsctl",
            "--may-exist",
            "add-br",
            "br-int",
            "--",
            "set",
            "bridge",
            "br-int",
            "protocols=OpenFlow13",
            "fail_mode=secure",
            "--",
            "set-controller",
            "br-int",
            "tcp:10.0.0.2:6653",
        ]
    ]


def test_domain_xml_uses_elementtree_fields():
    xml = build_domain_xml(
        "vm1",
        2,
        1024,
        "/var/lib/sdn/vm1.qcow2",
        "br-int",
        "02:00:00:00:00:01",
        "v-vm1",
        cloud_init_path="/var/lib/sdn/vm1-cidata.iso",
    )
    assert '<domain type="kvm">' in xml
    assert '<virtualport type="openvswitch"' in xml
    assert '<source bridge="br-int"' in xml
    assert "<acpi" in xml
    assert 'type="vnc"' in xml
    assert 'address="127.0.0.1"' in xml
    assert 'type="vga"' in xml
    assert 'file="/var/lib/sdn/vm1-cidata.iso"' in xml
    assert "<readonly" in xml


def test_invalid_switch_name_never_reaches_runner():
    runner = FakeRunner()
    try:
        OvsDriver(runner).put_bridge("br;shutdown", "tcp:10.0.0.2:6653")
    except ValueError as error:
        assert str(error) == "INVALID_NAME"
    else:
        raise AssertionError("unsafe bridge name should be rejected")
    assert runner.calls == []


def test_vm_resources_reject_boolean_and_fractional_values():
    for value in (True, 2.5, "2"):
        try:
            validate_vm(
                {
                    "name": "vm1",
                    "vcpu": value,
                    "memoire_mo": 1024,
                    "disque_go": 10,
                    "image": "debian.qcow2",
                },
                "/images",
            )
        except ValueError as error:
            assert str(error) == "INVALID_RESOURCES"
        else:
            raise AssertionError("resource values must be JSON integers")


def test_vm_password_refuse_un_lien_symbolique(tmp_path):
    import pytest

    target = tmp_path / "cible"
    target.write_text("contenu non-secret", encoding="utf-8")
    (tmp_path / ".vm-password").symlink_to(target)
    with pytest.raises(RuntimeError, match="VM_PASSWORD_INVALID"):
        LibvirtDriver(FakeRunner(), str(tmp_path)).vm_password()
    assert target.read_text(encoding="utf-8") == "contenu non-secret"


def test_commande_hors_liste_blanche_refusee():
    import pytest
    from sdn_agent.drivers.runner import ProcessRunner

    for argv in (["sh", "-c", "id"], ["curl", "http://exemple.invalide"], []):
        with pytest.raises(ValueError, match="COMMAND_NOT_ALLOWED"):
            ProcessRunner().run(argv)
    from sdn_agent.drivers.runner import ALLOWED_COMMANDS

    assert "genisoimage" in ALLOWED_COMMANDS


def test_decodage_json_ovsdb():
    from sdn_agent.drivers.ovs_driver import parse_ovs_json

    rows = parse_ovs_json(
        '{"headings":["name","options","mac"],"data":[["p1",["map",[["peer","p2"]]],["set",[]]]]}'
    )
    assert rows == [{"name": "p1", "options": {"peer": "p2"}, "mac": []}]
