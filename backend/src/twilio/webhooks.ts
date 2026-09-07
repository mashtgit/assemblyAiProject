import type { Config } from "../config.js";

export function buildVoiceUrl(cfg: Config): string {
  return `${cfg.publicBaseUrl}/twilio/voice`;
}
export function buildStatusUrl(cfg: Config): string {
  return `${cfg.publicBaseUrl}/twilio/status`;
}
export function isOurWebhook(url: string | null, cfg: Config): boolean {
  if (!url) return false;
  const v = buildVoiceUrl(cfg);
  const s = buildStatusUrl(cfg);
  return url === v || url === s;
}
export function isForeignWebhook(url: string | null, cfg: Config): boolean {
  if (!url) return false;
  return Boolean(url) && !isOurWebhook(url, cfg);
}