// Anything that would send a parent to their own computer to fix the connection. No answer through
// the connection may say it (AC-TOOLS-02), except product help about the VillageMetrics app itself.
export const DEVICE_INSTRUCTION = /\b(install|reinstall|download|npx|npm|restart|upgrade|new version|update available|VM_MCP_TOKEN|MCP token|config(uration)? file|reconfigur\w*|configure (the|your|Claude)|update (the|your|to|VillageMetrics|Claude)|(check|change|set) (the|your) (device|computer|phone))\b/i;
