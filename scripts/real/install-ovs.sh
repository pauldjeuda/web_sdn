#!/usr/bin/env bash
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Run this script with sudo on a disposable test host." >&2; exit 1; fi
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y openvswitch-switch
ovs-vsctl --version
echo "Open vSwitch installed. This script does not create or modify bridges."
