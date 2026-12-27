"""Lance l'agent en HTTPS avec authentification mutuelle (mTLS) lorsque les certificats sont fournis."""

import ssl
import sys

import uvicorn

from .config import load_settings


def main() -> int:
    settings = load_settings()
    options: dict[str, object] = {"host": settings.host, "port": settings.port, "log_level": "info"}
    if settings.mode == "real" and not (settings.tls_cert and settings.tls_key and settings.tls_ca):
        sys.stderr.write(
            "Mode réel : AGENT_TLS_CERT, AGENT_TLS_KEY et AGENT_TLS_CA sont obligatoires.\n"
        )
        return 2
    if settings.tls_cert:
        options.update(
            ssl_certfile=settings.tls_cert,
            ssl_keyfile=settings.tls_key,
            ssl_ca_certs=settings.tls_ca,
            ssl_cert_reqs=ssl.CERT_REQUIRED,
        )
    uvicorn.run("sdn_agent.main:app", **options)  # type: ignore[arg-type]
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
