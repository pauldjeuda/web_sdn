from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Settings:
    mode: str
    token: str
    images_dir: str
    disks_dir: str
    tls_cert: str
    tls_key: str
    tls_ca: str
    host: str
    ovs_datapath_type: str
    port: int


def load_settings() -> Settings:
    """Lit l'environnement à chaque appel : aucun secret n'est figé à l'import."""
    return Settings(
        mode=os.getenv("AGENT_MODE", "simulated"),
        token=os.getenv("ADAPTER_TOKEN", ""),
        images_dir=os.getenv("IMAGES_DIR", "/var/lib/sdn/images"),
        disks_dir=os.getenv("DISKS_DIR", "/var/lib/sdn/disks"),
        tls_cert=os.getenv("AGENT_TLS_CERT", ""),
        tls_key=os.getenv("AGENT_TLS_KEY", ""),
        tls_ca=os.getenv("AGENT_TLS_CA", ""),
        host=os.getenv("AGENT_HOST", "127.0.0.1"),
        ovs_datapath_type=os.getenv("OVS_DATAPATH_TYPE", ""),
        port=int(os.getenv("AGENT_PORT", "8443")),
    )
