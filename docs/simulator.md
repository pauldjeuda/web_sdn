# Simulateur

Le service `services/simulator` écoute sur le port 9000 et expose les familles `/controller`, `/infra` et `/sim`. Il démarre avec trois switchs, six machines, deux liens inter-switchs et un flux `NORMAL` de priorité 0 par switch. Les appels d’adaptateurs subissent la latence configurée par `SIM_LATENCY_MS` ; `/sim/faults` accepte notamment les pannes `partition`, `fail_next`, `switch_disconnect`, `link_down`, `controller_restart`, `drift_remove_flow`, `drift_add_foreign_flow`, `drift_add_managed_flow`, `drift_modify_flow`, `drift_remove_vm`, `drift_remove_bridge`, `drift_remove_link` et `vm_crash`.

`GET /sim/probe?src=<id>&dst=<id>` évalue les règles observées sur le graphe simulé. Les identifiants d’exemple sont visibles via `GET /sim/state`.
