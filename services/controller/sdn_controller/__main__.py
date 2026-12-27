"""Point d'entrée : os-ken 5 est une bibliothèque sans `osken-manager`, on lance donc le gestionnaire ici."""

import logging
import sys

from os_ken import cfg  # noqa: F401  (enregistre les options)
from os_ken.base.app_manager import AppManager
from os_ken.cfg import CONF

from .config import load_config


def main() -> int:
    config = load_config()
    if not config.token:
        sys.stderr.write("ADAPTER_TOKEN est obligatoire.\n")
        return 2
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    # Les options d'os-ken (découverte des liens LLDP, port OpenFlow) passent par sa propre CONF.
    from os_ken.topology import switches  # noqa: F401  (enregistre --observe-links)

    CONF(
        args=[
            "--observe-links",
            "--ofp-listen-host",
            config.ofp_host,
            "--ofp-tcp-listen-port",
            str(config.ofp_port),
        ],
        project="sdn-controller",
    )
    AppManager.run_apps(["sdn_controller.app"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
