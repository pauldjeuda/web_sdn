export type ControllerHealth = {
  status: 'ok';
  version: string;
  started_at: string;
  openflow: '1.3';
};
export type ControllerSwitch = {
  dpid: string;
  connected: boolean;
  connected_at: string | null;
  ports: Array<{ port_no: number; name: string; mac: string; state: 'up' | 'down' }>;
};
export type ObservedFlow = {
  cookie: string;
  table_id: number;
  priority: number;
  match: Record<string, unknown>;
  actions: unknown[];
  packet_count: number;
  byte_count: number;
  duration_sec: number;
};
export type BridgeObservation = {
  name: string;
  dpid: string;
  controller: string | null;
  fail_mode: string;
  protocols: string[];
  ports: Array<{ name: string; ofport: number; type: string; peer?: string }>;
};
export type VmObservation = {
  name: string;
  state: 'defined' | 'running' | 'shutoff';
  mac: string;
  bridge: string | null;
  port: string | null;
  vcpu: number;
  memoire_mo: number;
};
