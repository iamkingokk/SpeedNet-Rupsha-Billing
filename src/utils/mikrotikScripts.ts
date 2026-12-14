function escapeRouterOsString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '');
}

export function buildMikrotikSessionSnapshotScript(ingestUrl: string, secret: string): string {
  const safeUrl = escapeRouterOsString(ingestUrl);
  const safeSecret = escapeRouterOsString(secret);

  return `# RouterOS v7: install a complete PPPoE snapshot push for cloud-hosted portals.
/system scheduler remove [find where name="speednet-session-snapshot"]
/system script remove [find where name="speednet-session-snapshot"]
/system script add name="speednet-session-snapshot" policy=read,write,test source={
  :local activeSessions [/ppp active print as-value]
  :local sessionsJson [:serialize to=json value=$activeSessions]
  :local secret "${safeSecret}"
  :local secretJson [:serialize to=json value=$secret]
  :local payload ("{\\"secret\\":" . $secretJson . ",\\"sessions\\":" . $sessionsJson . "}")
  /tool fetch url="${safeUrl}" http-method=post http-header-field="Content-Type: application/json" http-data=$payload keep-result=no
}
/system scheduler add name="speednet-session-snapshot" start-time=startup interval=30s on-event="/system script run speednet-session-snapshot" policy=read,write,test
/system script run speednet-session-snapshot`;
}
