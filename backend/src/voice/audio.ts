// Twilio sends 20 ms μ-law 8 kHz frames (160 bytes); STT v3 requires 20-1000 ms
// chunks, so buffer five frames into 100 ms before forwarding.
export const TWILIO_FRAME_BYTES = 160;

export class MulawChunker {
  private buf: Buffer = Buffer.alloc(0);

  constructor(private readonly chunkBytes = TWILIO_FRAME_BYTES * 5) {}

  push(base64Payload: string): Buffer[] {
    const data = Buffer.from(base64Payload, "base64");
    this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
    const out: Buffer[] = [];
    while (this.buf.length >= this.chunkBytes) {
      out.push(this.buf.subarray(0, this.chunkBytes));
      this.buf = this.buf.subarray(this.chunkBytes);
    }
    return out;
  }

  flush(): Buffer | null {
    if (!this.buf.length) return null;
    const rest = this.buf;
    this.buf = Buffer.alloc(0);
    return rest;
  }
}
