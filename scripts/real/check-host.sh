#!/usr/bin/env bash
set -u
count=0
if [[ -r /proc/cpuinfo ]]; then
  count=$(egrep -c '(vmx|svm)' /proc/cpuinfo || true)
  echo "CPU virtualization flags: ${count:-0}"
else
  echo "/proc/cpuinfo is not readable"
fi
if command -v kvm-ok >/dev/null 2>&1; then kvm-ok || true; else echo "kvm-ok: not installed"; fi
for command_name in virsh ovs-vsctl ryu-manager python3; do
  if command -v "$command_name" >/dev/null 2>&1; then echo "$command_name: $($command_name --version 2>&1 | head -n 1)"; else echo "$command_name: missing"; fi
done
if [[ "${count:-0}" -eq 0 ]]; then echo "No hardware virtualization flag was detected." >&2; exit 1; fi
