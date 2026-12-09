/** Límite de tasa global con ventana deslizante: pocas solicitudes por minuto bastan para un Echo. */
export class SlidingWindowLimiter {
  readonly #hits: number[] = [];

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** `true` si la solicitud cabe; una rechazada no cuenta contra el límite. */
  allow(): boolean {
    const now = this.now();
    for (
      let first = this.#hits[0];
      first !== undefined && now - first >= this.windowMs;
      first = this.#hits[0]
    ) {
      this.#hits.shift();
    }
    if (this.#hits.length >= this.max) return false;
    this.#hits.push(now);
    return true;
  }
}
