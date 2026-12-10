export class SoundEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  public muted = false;
  public volume = 0.6;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  async playWavBytes(key: string, bytes: Uint8Array): Promise<void> {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;

    try {
      let buf = this.bufferCache.get(key);
      if (!buf) {
        const copy = bytes.slice().buffer;
        buf = await ctx.decodeAudioData(copy);
        this.bufferCache.set(key, buf);
      }
      if (this.muted) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = this.volume;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore autoplay blocks or non-standard WAV codecs gracefully
    }
  }

  clearCache(): void {
    this.bufferCache.clear();
  }
}
