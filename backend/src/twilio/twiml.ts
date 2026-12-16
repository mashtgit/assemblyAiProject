export function twimlResponse(xml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${xml}</Response>`;
}

function xmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&apos;");
}

export function buildMediaStreamTwiml(streamUrl: string, callId: string, agentId: string, token: string): string {
  return twimlResponse(
    `<Connect><Stream url="${xmlAttribute(streamUrl)}">` +
    `<Parameter name="callId" value="${xmlAttribute(callId)}"/>` +
    `<Parameter name="agentId" value="${xmlAttribute(agentId)}"/>` +
    `<Parameter name="token" value="${xmlAttribute(token)}"/>` +
    `</Stream></Connect>`,
  );
}
