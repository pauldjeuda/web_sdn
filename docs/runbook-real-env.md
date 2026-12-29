# Runbook réel KVM / Open vSwitch / contrôleur os-ken

Procédure détaillée avec cases à cocher : [`RECETTE-REELLE.md`](RECETTE-REELLE.md). Ce runbook en donne la vue d'ensemble.

**NON VALIDÉ EN ENVIRONNEMENT RÉEL pour libvirt/KVM et le datapath noyau.** Ce qui est exécutable en conteneur (OVS en espace utilisateur, contrôleur, agent, API en mode réel, mTLS) est validé par `bash scripts/lab/real-lab.sh test`. Exécuter la recette ci-dessous sur une machine Linux de test (Ubuntu/Debian récent, Python 3.12, accès console, sauvegarde de l'hôte). Toutes les commandes d'installation acceptent `--dry-run` pour afficher ce qu'elles feraient.

## 1. Préparer l'hôte

```bash
bash scripts/real/check-host.sh            # lecture seule : KVM, Python 3.12, outils
```

## 2. Certificats mTLS (sur un poste de confiance)

```bash
SDN_CERT_HOSTS="hote-kvm.example,10.0.0.5" bash scripts/real/gen-certs.sh ./certs
```

Produit une CA, un certificat client `platform` (pour l'API) et des certificats serveur `agent` et `controller`. Les clés sont en 0600 : ne jamais les versionner.

## 3. Installer tous les services sur l'hôte KVM

```bash
sudo bash scripts/real/install-all.sh --certs ./certs
```

Installe Open vSwitch, libvirt/QEMU, le contrôleur os-ken 5.0.0 et l'agent (venv Python 3.12 dédiés, utilisateur système `sdn`, unités systemd durcies `sdn-controller` et `sdn-agent`, jetons dans `/etc/sdn/adapter.token`, jamais dans une variable d'environnement). Étapes séparées possibles : `install-ovs.sh`, `install-libvirt.sh`, `install-controller.sh`, `install-agent.sh`, `install-certs.sh`. Retrait : `scripts/real/uninstall.sh` (`--purge-data` pour effacer les données).

## 4. Configurer la plateforme

Dans `.env` (jamais versionné) :

```
INFRA_MODE=real
CONTROLLER_URL=https://hote-kvm.example:8081
INFRA_URL=https://hote-kvm.example:8444
ADAPTER_CA_PATH=/chemin/ca.crt
ADAPTER_CERT_PATH=/chemin/platform.crt
ADAPTER_KEY_PATH=/chemin/platform.key
OVS_CONTROLLER_TARGET=tcp:127.0.0.1:6653
VM_WAIT_MS=60000
```

Le jeton `ADAPTER_TOKEN` doit être identique à celui de `/etc/sdn/adapter.token`. En mode réel, l'API refuse de démarrer si une URL n'est pas en https ou si la CA manque.

## 5. Initialiser le mode réel

```bash
npm run bootstrap:real     # crée l'administrateur (ADMIN_EMAIL / ADMIN_INITIAL_PASSWORD) et passe l'hôte en mode « reel »
```

Refuse une base contenant la topologie de démonstration.

## 6. Vérifier le contrat des adaptateurs avant tout usage

```bash
CONTRACT_MUTATE=1 npm run contract:real
```

Sans `CONTRACT_MUTATE`, le contrôle est en lecture seule. Variables : `CONTROLLER_URL`, `INFRA_URL`, `ADAPTER_*_PATH`, `CONTRACT_SKIP_CONTROLLER`, `CONTRACT_SKIP_INFRA`.

## 7. Dérouler la recette

Suivre `docs/PENDING-REAL-ENV.md` case par case (création de VM, trafic, meters, réconciliation, console). Ne conclure « validé » qu'après avoir coché chaque case.

## Limites connues

- Sonde de connectivité (`/connectivity/probe`) et console : non disponibles en mode réel (501).
- Tunnels multi-hôtes (VXLAN/GRE) non implémentés.
- Le canal OpenFlow entre OVS et le contrôleur est en TCP clair : garder le contrôleur sur la même machine (boucle locale).
