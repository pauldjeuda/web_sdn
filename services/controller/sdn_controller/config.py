from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Config:
    token: str
    rest_host: str
    rest_port: int
    tls: tuple[str, str, str] | None
    state_file: str | None
    request_timeout: float
    ofp_port: int
    ofp_host: str = "0.0.0.0"  # noqa: S104 — hôtes OVS distants ; 127.0.0.1 sur un hôte unique


def load_config() -> Config:
    cert, key, ca = (
        os.getenv(name, "")
        for name in ("CONTROLLER_TLS_CERT", "CONTROLLER_TLS_KEY", "CONTROLLER_TLS_CA")
    )
    return Config(
        token=os.getenv("ADAPTER_TOKEN", ""),
        rest_host=os.getenv("CONTROLLER_REST_HOST", "127.0.0.1"),
        rest_port=int(os.getenv("CONTROLLER_REST_PORT", "8080")),
        tls=(cert, key, ca) if cert and key and ca else None,
        state_file=os.getenv("CONTROLLER_STATE_FILE") or None,
        request_timeout=float(os.getenv("CONTROLLER_REQUEST_TIMEOUT", "5")),
        ofp_port=int(os.getenv("CONTROLLER_OFP_PORT", "6653")),
        ofp_host=os.getenv("CONTROLLER_OFP_HOST", "0.0.0.0"),  # noqa: S104
    )
