#!/usr/bin/env bash
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Run this script with sudo on a disposable test host." >&2; exit 1; fi
id sdnagent >/dev/null 2>&1 || useradd --system --home-dir /var/lib/sdn-agent --create-home --shell /usr/sbin/nologin sdnagent
usermod -a -G libvirt sdnagent
install -d -o root -g sdnagent -m 0750 /opt/sdn/agent
echo "Create a Python 3.12 venv in /opt/sdn/agent, install the reviewed wheel, and add a restricted systemd unit."
echo "Do not grant general sudo. Restrict the unit to the approved ovs-vsctl, virsh, qemu-img, and ip operations."
